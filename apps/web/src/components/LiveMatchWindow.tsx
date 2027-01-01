import { CriticalNotice, FloatingNotice } from "@/components/ui/notice";
import { TextHint } from "@/components/ui/tooltip";
import {
  INSTRUCTION_COOLDOWN_MS,
  instructionSecondsLeft,
  latestTactics,
  matchCommandsOpen,
} from "@rugbyteam-manager/schemas/match-tactics";
import type { SavedTactic, TacticId } from "@rugbyteam-manager/schemas/match-tactics";
import { assertServiceResult } from "@/lib/manager-data";
import { useDashboardRevision, useDashboardWrite } from "./DashboardRefresh";
import { useRecovery, useRecoveryPending } from "@/components/RecoveryProvider";
import { BotAvatar, TeamName } from "./BotAvatar";
import { localDateTime } from "@/lib/local-time";
import { useEffectEvent, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  applyMatchEvent,
  initialProgress,
  matchClock,
  mergeMatchSnapshot,
  readMatchSnapshot,
  displayedTactics,
  readTacticReceipt,
  COUNTDOWN_WINDOW_MS,
  LIVE_MATCH_WINDOW_MS,
} from "@/lib/live-match";
import type { CSSProperties, ReactNode } from "react";
import { DEFAULT_KIT_COLOR, normalizeKitColor, matchKit } from "@rugbyteam-manager/schemas";
import { trackViewer } from "@/lib/viewer-attendance";
import { loadAmplifyDataClient } from "@/lib/load-amplify-data-client";
import { MatchFlowNotification } from "@/components/MatchFlowNotification";
import type { MatchFlowKind } from "@/components/MatchFlowNotification";
import type { SeasonMatchItem } from "./SeasonScheduleView";

interface TacticalInstruction {
  id: TacticId;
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

function matchTeam(match: SeasonMatchItem, home: boolean) {
  return home ? (
    <TeamName name={match.homeTeamName} bot={match.homeIsBot} />
  ) : (
    <TeamName name={match.awayTeamName} bot={match.awayIsBot} />
  );
}

function matchup(match: SeasonMatchItem, separator: string = "vs") {
  return (
    <>
      {matchTeam(match, true)} {separator} {matchTeam(match, false)}
    </>
  );
}

interface MatchActionEvent {
  id: string;
  minuteLabel: string;
  text: ReactNode;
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
  kit: teamKit,
  bot,
  align = "left",
}: {
  teamName: string;
  kit: MatchTeamKit;
  bot: boolean;
  align?: "left" | "right";
}) {
  const kit = bot ? matchKit(true) : teamKit;
  const swatch = `inline-block h-3 w-3 rounded-sm border border-slate-500 ${bot ? "robot-kit" : ""}`;
  return (
    <div
      aria-label={`${teamName} kit colors`}
      className={`mt-1 flex items-center gap-2 text-[0.5625rem] text-slate-400 ${align === "right" ? "justify-end" : "justify-start"}`}
    >
      <span className="inline-flex items-center gap-1">
        Jersey
        <span
          aria-label={`Jersey ${kit.jerseyColor}`}
          className={swatch}
          style={{ backgroundColor: kit.jerseyColor }}
        />
      </span>
      <span className="inline-flex items-center gap-1">
        Shorts
        <span
          aria-label={`Shorts ${kit.shortsColor}`}
          className={swatch}
          style={{ backgroundColor: kit.shortsColor }}
        />
      </span>
    </div>
  );
}

export interface LiveMatchWindowProps {
  myTeamId: string;
  incompleteLineup?: boolean;
  matches: ReadonlyArray<SeasonMatchItem>;
  manualMatch?: SeasonMatchItem | null;
  onManualMatchClosed?: () => void;
  onPresenceIssue?: (unconfirmed: boolean) => void;
  onInstructionIssue?: (unconfirmed: boolean) => void;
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

export function LiveMatchWindow({
  myTeamId,
  incompleteLineup = false,
  matches,
  manualMatch = null,
  onManualMatchClosed,
  onMatchCompleted,
  onPresenceIssue,
  onInstructionIssue,
}: LiveMatchWindowProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [active, setActive] = useState<SeasonMatchItem | null>(null);
  const [finishedId, setFinishedId] = useState<string | null>(null);
  const mine = useMemo(
    () =>
      matches.filter(
        (match) =>
          match.id !== finishedId &&
          (match.homeTeamId === myTeamId || match.awayTeamId === myTeamId),
      ),
    [matches, finishedId, myTeamId],
  );
  const next = mine
    .filter(
      (m) => m.status === "scheduled" && parseMatchKickoffMs(m) + LIVE_MATCH_WINDOW_MS > nowMs,
    )
    .sort((a, b) => parseMatchKickoffMs(a) - parseMatchKickoffMs(b))[0];
  const nextKickoff = next ? parseMatchKickoffMs(next) : undefined;
  const candidate =
    active ??
    manualMatch ??
    mine.find((m) => m.status === "live") ??
    (next && nextKickoff !== undefined && nextKickoff - nowMs <= COUNTDOWN_WINDOW_MS ? next : null);

  // Sleep until the five-minute window. A visible match owns the precise clock.
  useEffect(() => {
    let timer: number | undefined;
    function wake() {
      window.clearTimeout(timer);
      const now = Date.now();
      setNowMs(now);
      if (document.hidden || nextKickoff === undefined) {
        return;
      }
      const delay = nextKickoff - COUNTDOWN_WINDOW_MS - now;
      if (delay > 0) {
        timer = window.setTimeout(wake, Math.min(delay, 2_147_483_647));
      }
    }
    wake();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("pageshow", wake);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("pageshow", wake);
    };
  }, [nextKickoff, active?.id]);

  if (!candidate) {
    return null;
  }
  const manual = manualMatch?.id === candidate.id;
  return (
    <MatchSession
      key={JSON.stringify([candidate.id, myTeamId])}
      candidateMatch={candidate}
      myTeamId={myTeamId}
      incompleteLineup={incompleteLineup}
      onPresenceIssue={onPresenceIssue}
      manual={manual}
      onActive={() => setActive(candidate)}
      onInstructionIssue={onInstructionIssue}
      onCompleted={(homeScore, awayScore) =>
        onMatchCompleted(
          { ...candidate, status: "completed", homeScore, awayScore },
          manual ? "manual" : "scheduled",
        )
      }
      onRelease={() => {
        setFinishedId(candidate.id);
        setActive(null);
        setNowMs(Date.now());
        if (manual) {
          onManualMatchClosed?.();
        }
      }}
    />
  );
}

function MatchSession({
  candidateMatch,
  myTeamId,
  incompleteLineup,
  onPresenceIssue,
  manual,
  onActive,
  onCompleted,
  onInstructionIssue,
  onRelease,
}: {
  candidateMatch: SeasonMatchItem;
  myTeamId: string;
  incompleteLineup: boolean;
  onPresenceIssue?: LiveMatchWindowProps["onPresenceIssue"];
  manual: boolean;
  onActive: () => void;
  onCompleted: (homeScore: number, awayScore: number) => void;
  onInstructionIssue?: LiveMatchWindowProps["onInstructionIssue"];
  onRelease: () => void;
}) {
  const recover = useRecovery();
  const recovering = useRecoveryPending();
  const revision = useDashboardRevision();
  const beginWrite = useDashboardWrite();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [lineupWarning, setLineupWarning] = useState(false);

  const [progress, setProgress] = useState(() => ({
    ...initialProgress(candidateMatch.liveStartedAtIso),
    sequence: -1,
  }));
  const {
    homeScore: displayHomeScore,
    awayScore: displayAwayScore,
    finished: isMatchFinished,
    started,
  } = progress;
  const [nowMs, setNowMs] = useState(() => Date.now());
  const kickoff = parseMatchKickoffMs(candidateMatch);
  const clock = matchClock(nowMs, kickoff, started, isMatchFinished);
  const matchId = candidateMatch.id;
  const homeId = candidateMatch.homeTeamId;
  const [matchKitColors, setMatchKitColors] = useState<MatchKitColors>(DEFAULT_MATCH_KIT_COLORS);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [commandError, setCommandError] = useState<string | null>(null);
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const [checkingTactics, setCheckingTactics] = useState(false);
  function recheckTactics() {
    setCheckingTactics(true);
    setReconnectNonce((value) => value + 1);
  }
  const [settings, setSettings] = useState<Array<SavedTactic>>([]);
  const [pending, setPending] = useState<TacticId>();
  const [tacticsReady, setTacticsReady] = useState(false);
  const switches = displayedTactics(settings);
  const sending = useRef(false);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const secondsLeft = instructionSecondsLeft(cooldownUntil, nowMs);
  const controlsReady = tacticsReady && progress.sequence >= 0 && !secondsLeft && !pending;

  // Draggable splitter percentages
  const [leftColPct, setLeftColPct] = useState<number>(64);
  const [topRowPct, setTopRowPct] = useState<number>(56);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const leftColRef = useRef<HTMLDivElement | null>(null);
  const draggingAxisRef = useRef<"horizontal" | "vertical" | null>(null);

  // The clock is based on absolute timestamps, so dropped frames and background
  // tabs cannot accumulate drift. The server may start after scheduled kick-off.
  useEffect(() => {
    if (isMatchFinished) {
      return;
    }
    let timer: number | undefined;
    function tick() {
      window.clearTimeout(timer);
      if (document.hidden) {
        return;
      }
      const now = Date.now();
      setNowMs(now);
      const phase = (((now - (started ?? kickoff)) % 1000) + 1000) % 1000;
      timer = window.setTimeout(tick, 1000 - phase);
    }
    tick();
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("pageshow", tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("pageshow", tick);
    };
  }, [kickoff, started, isMatchFinished]);

  const keepMatch = useEffectEvent(onActive);
  const notifyCompletion = useEffectEvent(onCompleted);
  const release = useEffectEvent(onRelease);
  const notified = useRef(false);
  const due = nowMs >= kickoff || started !== null || manual || candidateMatch.status === "live";
  useEffect(() => {
    if (due) {
      keepMatch();
    }
  }, [due]);
  useEffect(() => {
    if (!isMatchFinished) {
      return;
    }
    if (!notified.current) {
      notified.current = true;
      notifyCompletion(displayHomeScore, displayAwayScore);
    }
    if (!isModalOpen) {
      release();
    }
  }, [isMatchFinished, isModalOpen, displayHomeScore, displayAwayScore]);

  // Keep the subscription while the viewer closes and reopens the window.
  // Subscribe when Watch becomes available, before scheduled kick-off.
  const observe = clock.canWatch || (due && !isMatchFinished);
  const readSession = useRef<(() => void) | null>(null);
  function watch() {
    setIsModalOpen(true);
    if (due) {
      readSession.current?.();
    }
    if (started === null && candidateMatch.status === "scheduled" && incompleteLineup) {
      setLineupWarning(true);
    }
  }

  // Following the score in the header does not count as attending. The
  // window can open before kick-off, mid-match or again after a close.
  const viewerOpen = useEffectEvent(() => isModalOpen);
  const viewerFinished = useEffectEvent(
    () => isMatchFinished || (started !== null && Date.now() >= started + LIVE_MATCH_WINDOW_MS),
  );
  const reportPresence = useEffectEvent((unconfirmed: boolean) => onPresenceIssue?.(unconfirmed));
  const attending =
    isModalOpen && !isMatchFinished && (started === null || nowMs < started + LIVE_MATCH_WINDOW_MS);
  useEffect(() => {
    if (!attending) {
      return;
    }
    return trackViewer(
      window,
      async ({ commandId, payload }) => {
        const client = await loadAmplifyDataClient();
        const result = await client.mutations.submitMatchCommand({
          matchId,
          managerProfileId: myTeamId,
          commandId,
          commandType: "watch",
          payload,
        });
        assertServiceResult(result.errors, "Could not confirm attendance.", !!result.data);
      },
      reportPresence,
      viewerFinished,
    );
  }, [attending, matchId, myTeamId]);

  const reportInstruction = useEffectEvent((unavailable: boolean) =>
    onInstructionIssue?.(unavailable),
  );
  const showTacticFailure = useEffectEvent(() => {
    if (isModalOpen) {
      recover(new Error("Could not reconnect to the tactical settings."), recheckTactics);
    }
  });
  useEffect(() => {
    if (!observe) {
      return;
    }
    let disposed = false;
    let subscription: { unsubscribe: () => void } | undefined;
    let reading = false;
    let readAgain = false;
    let stopListening: (() => void) | undefined;
    function interrupted(error: unknown) {
      if (disposed) {
        return;
      }
      if (!recover(error, () => setReconnectNonce((n) => n + 1))) {
        setSessionError(error instanceof Error ? error.message : "Could not load this match.");
      }
    }
    async function connect() {
      const [client, { onMatchReconnect }] = await Promise.all([
        loadAmplifyDataClient(),
        import("@/lib/match-reconnect"),
      ]);
      if (disposed) {
        return;
      }
      async function refresh() {
        if (disposed) {
          return;
        }
        if (reading) {
          readAgain = true;
          return;
        }
        reading = true;
        try {
          const { data, errors } = await client.queries.getActiveMatchSession({
            matchId,
            managerProfileId: myTeamId,
          });
          if (disposed) {
            return;
          }
          assertServiceResult(errors, "Could not reconnect to the match session.", !!data);
          const {
            match,
            progress: saved,
            tactics,
            tacticsAvailable,
            canManage,
            lineupWarning: warn,
            instructionAt,
          } = readMatchSnapshot(data);
          if (warn || saved.sequence >= 0) {
            setLineupWarning(warn);
          }
          setCooldownUntil((current) => Math.max(current, instructionAt + INSTRUCTION_COOLDOWN_MS));
          setSettings((current) => latestTactics(current, tactics));
          setTacticsReady(tacticsAvailable && canManage);
          reportInstruction(!tacticsAvailable);
          if (!tacticsAvailable) {
            showTacticFailure();
          }
          setProgress((current) => mergeMatchSnapshot(current, saved));
          setMatchKitColors({
            home: {
              jerseyColor: normalizeKitColor(match.homeJerseyColor),
              shortsColor: normalizeKitColor(match.homeShortsColor),
            },
            away: {
              jerseyColor: normalizeKitColor(match.awayJerseyColor),
              shortsColor: normalizeKitColor(match.awayShortsColor),
            },
          });
          setSessionError(null);
        } catch (error) {
          interrupted(error);
        } finally {
          reading = false;
          if (!disposed && readAgain) {
            readAgain = false;
            void refresh();
          }
        }
      }
      subscription = client.models.MatchLiveEvent.onCreate().subscribe({
        next: (event) => {
          if (disposed || event.matchId !== matchId) {
            return;
          }
          if (event.eventType === "started" && viewerOpen()) {
            void refresh();
          }
          setProgress((current) =>
            applyMatchEvent(
              current,
              homeId,
              Number(event.sequence),
              String(event.eventType),
              event.payload,
            ),
          );
        },
        error: () => interrupted(new Error("The live match connection was interrupted.")),
      });
      readSession.current = () => void refresh();
      stopListening = onMatchReconnect(readSession.current);
      await refresh();
    }
    void connect()
      .catch(interrupted)
      .finally(() => {
        if (!disposed) {
          setCheckingTactics(false);
        }
      });
    return () => {
      disposed = true;
      readSession.current = null;
      stopListening?.();
      subscription?.unsubscribe();
    };
  }, [observe, matchId, homeId, myTeamId, reconnectNonce, revision, recover]);

  // Only reconcile missing milestones. Normal one-second ticks never query the server.
  const lastRead = useRef(0);
  useEffect(() => {
    if (!due || recovering || isMatchFinished || document.hidden || !readSession.current) {
      return;
    }
    const age = nowMs - (started ?? kickoff);
    const missingStart = started === null || progress.sequence < 0;
    const nextEvent = missingStart ? 0 : (progress.sequence + 1) * 60_000;
    const missedTry = progress.tries.length < progress.sequence;
    if (!missedTry && age < nextEvent + 2000) {
      return;
    }
    const retryDelay = age - nextEvent < 15_000 ? 4000 : 30_000;
    if (nowMs - lastRead.current < retryDelay) {
      return;
    }
    lastRead.current = nowMs;
    readSession.current();
  }, [due, nowMs, kickoff, started, isMatchFinished, progress, recovering]);

  const actionLog: Array<MatchActionEvent> = [];
  if (started !== null || progress.sequence > 0) {
    actionLog.push({
      id: "kickoff",
      minuteLabel: "0:00",
      text: <>Kick-off! {matchup(candidateMatch)}.</>,
      highlight: false,
    });
  }
  for (const entry of progress.tries) {
    actionLog.push({
      id: "try-" + entry.sequence,
      minuteLabel: entry.sequence + ":00",
      text: (
        <>
          TRY! {matchTeam(candidateMatch, entry.home)} score. {entry.homeScore} – {entry.awayScore}.
        </>
      ),
      highlight: true,
    });
  }
  if (isMatchFinished) {
    actionLog.push({
      id: "fulltime",
      minuteLabel: "4:00",
      text: <>Full-time: {matchup(candidateMatch, displayHomeScore + " – " + displayAwayScore)}.</>,
      highlight: true,
    });
  }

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
    window.addEventListener("pointercancel", handlePointerUp);
    window.addEventListener("blur", handlePointerUp);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
      window.removeEventListener("blur", handlePointerUp);
    };
  }, []);

  async function toggleTactic(switchId: TacticId) {
    if (
      !matchCommandsOpen(started, Date.now(), isMatchFinished) ||
      !controlsReady ||
      sending.current ||
      Date.now() < cooldownUntil
    ) {
      return;
    }
    const enabled = !switches[switchId];
    sending.current = true;
    const endWrite = beginWrite();
    setPending(switchId);
    setCommandError(null);
    try {
      const client = await loadAmplifyDataClient();
      // Loading the data client can take us past the last second of play.
      if (!matchCommandsOpen(started, Date.now(), isMatchFinished)) {
        return;
      }
      const commandId = crypto.randomUUID();
      const result = await client.mutations.submitMatchCommand({
        matchId,
        managerProfileId: myTeamId,
        commandId,
        commandType: "strategy",
        payload: { switchId, enabled },
      });
      assertServiceResult(result.errors, "Could not save this tactic.");
      const saved = readTacticReceipt(result.data, commandId, switchId);
      const until = Number(saved.version.slice(0, 13)) + INSTRUCTION_COOLDOWN_MS;
      setNowMs(Date.now());
      setCooldownUntil((current) => Math.max(current, until));
      onInstructionIssue?.(false);
      setSettings((current) => latestTactics(current, [saved]));
    } catch (error) {
      // Retry reads the outcome of the original request. Never resend a toggle.
      onInstructionIssue?.(true);
      setTacticsReady(false);
      if (!recover(error, recheckTactics)) {
        setCommandError(error instanceof Error ? error.message : "Could not save this tactic.");
        readSession.current?.();
      }
    } finally {
      sending.current = false;
      endWrite();
      setPending(undefined);
    }
  }

  const leftColumnStyle: CSSProperties & { "--left-column-width": string } = {
    "--left-column-width": `${leftColPct}%`,
  };
  const topRowStyle: CSSProperties & { "--top-row-height": string } = {
    "--top-row-height": `${topRowPct}%`,
  };

  const candidateKit = matchKitColors;
  return (
    <>
      <MatchFlowNotification
        flow={getMatchFlowKind(candidateMatch, myTeamId, manual)}
        match={candidateMatch}
        score={displayHomeScore + " - " + displayAwayScore}
        clock={clock}
        onWatch={watch}
      />
      {isModalOpen &&
        createPortal(
          <div className="fixed inset-0 z-[80] text-slate-100 flex items-center justify-center bg-slate-950/80 p-3 backdrop-blur-sm sm:p-6">
            <div className="flex h-[calc(100dvh-1.5rem)] w-[95vw] max-w-7xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl sm:h-[90vh]">
              {sessionError && <CriticalNotice message={sessionError} />}
              {/* Modal Header */}
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-slate-800 bg-slate-950 px-3 py-2.5 sm:flex-nowrap sm:px-5 sm:py-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap sm:gap-3">
                  <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-400" />
                  <h2 className="font-heading text-sm font-bold uppercase tracking-wider text-white">
                    live match window
                  </h2>
                  <span className="text-xs text-slate-400">
                    {localDateTime(candidateMatch.matchDateGmt, candidateMatch.matchTimeGmt)}
                  </span>
                </div>
                <button
                  aria-description="Close the Live Match Window. You can open it again later with the Watch button while the match is still in progress."
                  type="button"
                  aria-label="Close live match window"
                  onClick={() => setIsModalOpen(false)}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-sm font-bold text-slate-300 transition hover:border-slate-500 hover:text-white"
                >
                  ×
                </button>
              </div>

              {lineupWarning && !isMatchFinished && (
                <FloatingNotice
                  durationMs={2000}
                  message="Your published starting XV is incomplete. Check your vacant positions."
                />
              )}
              {commandError && (
                <FloatingNotice message={commandError} onDismiss={() => setCommandError(null)} />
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
                  {/* Upper-Left Subview: Rugby Pitch + Scoreboard + countdown */}
                  <div
                    style={topRowStyle}
                    className="flex h-auto min-h-60 flex-col justify-between bg-slate-950 p-3 sm:p-4 lg:h-[var(--top-row-height)] lg:min-h-0"
                  >
                    {/* Scoreboard & Clock */}
                    <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 rounded-xl border border-slate-800 bg-card px-2 py-2.5 sm:px-4">
                      <div className="min-w-0 flex-1">
                        <p className="text-2xs uppercase tracking-wider text-slate-400">
                          Home{candidateMatch.homeIsBot && <BotAvatar />}
                        </p>
                        <p className="truncate text-sm font-bold text-white">
                          {matchTeam(candidateMatch, true)}
                        </p>
                        <MatchKitSwatches
                          teamName={candidateMatch.homeTeamName}
                          kit={candidateKit.home}
                          bot={candidateMatch.homeIsBot}
                        />
                      </div>

                      <div className="mx-1 flex items-center gap-1.5 sm:mx-4 sm:gap-4">
                        <span className="font-mono text-xl font-black text-emerald-400 sm:text-2xl">
                          {displayHomeScore}
                        </span>
                        <div className="rounded-lg border border-slate-700 bg-card-deep px-2 py-1 text-center sm:px-3">
                          <div className="font-mono text-sm font-bold text-amber-400">
                            {clock.time}
                          </div>
                          <div className="text-3xs uppercase tracking-wider text-slate-400">
                            {clock.label}
                          </div>
                        </div>
                        <span className="font-mono text-xl font-black text-emerald-400 sm:text-2xl">
                          {displayAwayScore}
                        </span>
                      </div>

                      <div className="min-w-0 flex-1 text-right">
                        <p className="text-2xs uppercase tracking-wider text-slate-400">
                          Away{candidateMatch.awayIsBot && <BotAvatar />}
                        </p>
                        <p className="truncate text-sm font-bold text-white">
                          {matchTeam(candidateMatch, false)}
                        </p>
                        <MatchKitSwatches
                          teamName={candidateMatch.awayTeamName}
                          kit={candidateKit.away}
                          bot={candidateMatch.awayIsBot}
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
                        <line
                          x1="155"
                          y1="10"
                          x2="155"
                          y2="310"
                          stroke="#a7f3d0"
                          strokeWidth="1.5"
                        />
                        <line
                          x1="445"
                          y1="10"
                          x2="445"
                          y2="310"
                          stroke="#a7f3d0"
                          strokeWidth="1.5"
                        />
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
                        <line
                          x1="540"
                          y1="142"
                          x2="540"
                          y2="178"
                          stroke="#fbbf24"
                          strokeWidth="4"
                        />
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
                    aria-description="Drag this divider up or down to give more space to the pitch or the tactical panel."
                    role="separator"
                    aria-orientation="horizontal"
                    data-drag-handle=""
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
                      <span className="text-xs tabular-nums text-sky-200" role="status">
                        {isMatchFinished ? (
                          "Full time"
                        ) : pending || checkingTactics ? (
                          <strong className="text-amber-300">
                            {pending
                              ? "Waiting for server confirmation…"
                              : "Checking saved tactics with the server…"}
                          </strong>
                        ) : secondsLeft ? (
                          `Next instruction in ${secondsLeft}s`
                        ) : (
                          "Hover over a switch for tactical details"
                        )}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {TACTICAL_INSTRUCTIONS.map((instr) => {
                        const isOn = Boolean(switches[instr.id]);
                        return (
                          <TextHint key={instr.id} text={instr.tooltip}>
                            <div
                              className={`relative flex items-center justify-between rounded-xl border p-3 transition ${
                                isOn
                                  ? "border-emerald-500/60 bg-emerald-500/10"
                                  : "border-slate-800 bg-slate-950/70 hover:border-slate-700"
                              }`}
                            >
                              <div className="pr-3">
                                <p className="font-name text-[length:calc(var(--text-3xs)+var(--name-size-increase,0rem))] uppercase tracking-wider text-slate-400">
                                  {instr.category}
                                </p>
                                <p className="font-button text-xs font-semibold text-slate-100">
                                  {instr.label}
                                </p>
                              </div>

                              <button
                                type="button"
                                role="switch"
                                aria-checked={isOn}
                                aria-label={instr.label}
                                disabled={
                                  !matchCommandsOpen(started, nowMs, isMatchFinished) ||
                                  !controlsReady
                                }
                                aria-busy={pending === instr.id}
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
                            </div>
                          </TextHint>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Vertical Draggable Splitter */}
                <div
                  aria-description="Drag this divider left or right to give more space to the pitch and tactical panel or to the match commentary."
                  role="separator"
                  aria-orientation="vertical"
                  data-drag-handle=""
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
          </div>,
          document.body,
        )}
    </>
  );
}
