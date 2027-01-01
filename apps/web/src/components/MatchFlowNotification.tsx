import { TextHint } from "@/components/ui/tooltip";
import { TeamName } from "./BotAvatar";
import type { SeasonMatchItem } from "./SeasonScheduleView";
import type { matchClock } from "@/lib/live-match";

const flows = {
  championship: ["Championship match", "border-green-500 bg-green-800"],
  cup: ["Cup match", "border-green-500 bg-green-800"],
  "incoming-friendly": ["Friendly match", "border-orange-500 bg-orange-700"],
  "incoming-challenge": ["Ranking challenge", "border-red-500 bg-red-800"],
  "outgoing-friendly": ["Friendly match", "border-blue-500 bg-blue-800"],
  "outgoing-challenge": ["Ranking challenge", "border-blue-500 bg-blue-800"],
} as const;

export type MatchFlowKind = keyof typeof flows;

interface MatchFlowNotificationProps {
  flow: MatchFlowKind;
  match: SeasonMatchItem;
  score: string;
  clock: ReturnType<typeof matchClock>;
  onWatch: () => void;
}

export function MatchFlowNotification({
  flow,
  match,
  score,
  clock,
  onWatch,
}: MatchFlowNotificationProps) {
  if (!clock.visible) {
    return null;
  }
  const [title, palette] = flows[flow];
  const teams = match.homeTeamName + " - " + match.awayTeamName;
  return (
    <section
      aria-label={title}
      className={`match-notice flex min-w-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-1.5 py-1 text-xs font-semibold text-white sm:gap-3 sm:px-3 sm:text-sm ${palette}`}
    >
      <TextHint functional text={teams}>
        <div className="flex min-w-0 flex-1 items-center justify-center gap-1">
          <span className="truncate">
            <TeamName name={match.homeTeamName} bot={match.homeIsBot} />
          </span>
          <span aria-hidden="true">-</span>
          <span className="truncate">
            <TeamName name={match.awayTeamName} bot={match.awayIsBot} />
          </span>
        </div>
      </TextHint>
      <span className="shrink-0 font-bold tabular-nums" aria-live="polite" aria-atomic="true">
        {score}
      </span>
      <TextHint functional text={clock.label}>
        <span
          role="timer"
          aria-label={clock.label}

          className={
            clock.canWatch
              ? "shrink-0 font-mono font-bold"
              : "order-last shrink-0 font-mono font-bold"
          }
        >
          {clock.time}
        </span>
      </TextHint>
      <button
        aria-description="Open the Live Match Window to follow the match's progress and give tactical instructions to your own team. You can start watching 10 seconds before kick-off."
        type="button"
        disabled={!clock.canWatch}
        onClick={onWatch}
        className="h-8 shrink-0 rounded-md border border-white bg-white px-2 font-bold text-slate-950 enabled:hover:border-sky-300 disabled:cursor-not-allowed disabled:opacity-65"
      >
        Watch
      </button>
    </section>
  );
}
