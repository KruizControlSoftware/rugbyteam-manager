export type MatchFlowKind =
  | "championship"
  | "cup"
  | "incoming-friendly"
  | "incoming-challenge"
  | "outgoing-friendly"
  | "outgoing-challenge";

export type MatchNoticeState = "request" | "countdown" | "in-progress" | "completed";

interface MatchFlowNotificationProps {
  flow: MatchFlowKind;
  state: MatchNoticeState;
  teams: string;
  countdown?: string;
  score?: string;
  kickoffTimeGmt?: string;
  onOpen?: () => void;
}

const flowPresentation: Record<
  MatchFlowKind,
  { title: string; palette: { shell: string; timer: string; border: string } }
> = {
  championship: {
    title: "Championship match",
    palette: {
      shell: "border-green-500 bg-green-800 text-white",
      timer: "text-white",
      border: "border-green-500",
    },
  },
  cup: {
    title: "Cup match",
    palette: {
      shell: "border-green-500 bg-green-800 text-white",
      timer: "text-white",
      border: "border-green-500",
    },
  },
  "incoming-friendly": {
    title: "Friendly match",
    palette: {
      shell: "border-orange-500 bg-orange-800 text-white",
      timer: "text-white",
      border: "border-orange-500",
    },
  },
  "incoming-challenge": {
    title: "Ranking challenge",
    palette: {
      shell: "border-red-500 bg-red-800 text-white",
      timer: "text-white",
      border: "border-red-500",
    },
  },
  "outgoing-friendly": {
    title: "Friendly match",
    palette: {
      shell: "border-blue-500 bg-blue-800 text-white",
      timer: "text-white",
      border: "border-blue-500",
    },
  },
  "outgoing-challenge": {
    title: "Ranking challenge",
    palette: {
      shell: "border-blue-500 bg-blue-800 text-white",
      timer: "text-white",
      border: "border-blue-500",
    },
  },
};

function getStateLabel(state: MatchNoticeState) {
  switch (state) {
    case "request":
      return "Challenge received";
    case "countdown":
      return "Kick-off approaching";
    case "in-progress":
      return "Match in progress";
    case "completed":
      return "Match completed";
  }
}

export function MatchFlowNotification({
  flow,
  state,
  teams,
  countdown,
  score,
  kickoffTimeGmt,
  onOpen,
}: MatchFlowNotificationProps) {
  const presentation = flowPresentation[flow];
  return (
    <section
      aria-live="polite"
      className={`mx-auto flex w-full max-w-xl flex-wrap items-center justify-between gap-3 rounded-xl border-2 px-4 py-3 shadow-xl ${presentation.palette.shell}`}
    >
      <div className="min-w-0 flex-1">
        <p className="text-xs font-bold uppercase tracking-wide">
          {presentation.title} · {getStateLabel(state)}
        </p>
        <p className="mt-1 truncate text-sm font-semibold">{teams}</p>
        {state === "countdown" && countdown && (
          <p
            className={`mt-1 font-mono text-3xl font-black tabular-nums ${presentation.palette.timer}`}
          >
            {countdown}
          </p>
        )}
        {state === "countdown" && kickoffTimeGmt && (
          <p className="mt-1 text-xs font-medium">Kick-off at {kickoffTimeGmt} GMT</p>
        )}
        {state !== "countdown" && score && <p className="mt-1 text-sm font-bold">{score}</p>}
      </div>
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          className={`min-h-11 shrink-0 rounded-lg border px-4 py-2 text-sm font-bold transition hover:bg-white ${presentation.palette.border} bg-white text-slate-950`}
        >
          Open Live Match Window
        </button>
      ) : null}
    </section>
  );
}
