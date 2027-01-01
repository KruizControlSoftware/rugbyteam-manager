import type { ReactNode } from "react";
import { useState } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ScheduledMatchFixture } from "@rugbyteam-manager/schemas";
import { DEFAULT_AVATAR_128 } from "@/lib/avatar";
import { BOT_AVATAR } from "./BotAvatar";

export const competitions = {
  league: {
    label: "Championship",
    color: "text-green-400",
    // Stepped podium with the places cut out in the conventional 2–1–3 order.
    path: [
      "M0 9h8V3h8v9h8v10H0Z",
      "M2 12h4v4H3.5v1H6v1.5H2v-4h2.5v-1H2Z",
      "M10 8l2-1.5h1.2V13h-1.6V8.7L10 9.8Z",
      "M18 14h4v6h-4v-1.4h2.5v-1H19v-1.2h1.5v-1H18Z",
    ].join(" "),
  },
  cup: {
    label: "Cup",
    color: "text-cyan-400",
    path: "M5 2h14v2h4v2c0 4.2-2.6 7.1-6.4 7.9a7 7 0 0 1-3.1 2v3.2H17l1 3H6l1-3h3.5v-3.2a7 7 0 0 1-3.1-2C3.6 13.1 1 10.2 1 6V4h4zm0 4H3c0 2.4 1 4.1 2.9 5.2C5.3 9.6 5 7.9 5 6zm14 0c0 1.9-.3 3.6-.9 5.2C20 10.1 21 8.4 21 6z",
  },
  challenge: {
    label: "Challenge",
    color: "text-purple-400",
    path: "M1 1l5 1 11 12 2-2 2 2-2.4 2.4 4.4 4.4-2.2 2.2-4.4-4.4L14 21l-2-2 2-2L2 6zM23 1l-1 5-7 6.3-3-3L18 2zM9 13l2 2-2 2 2 2-2 2-2-2-4 4-2-2 4-4-2-2 2-2 2 2z",
  },
  friendly: {
    label: "Friendly",
    color: "text-white",
    path: "M23.7 8.2 21 9.8c-1.6 6.5-6.1 8.6-12.1 8.3L4.1 22l.5-4-4-1.8 6.3-2.6C4.1 12 2.1 9 .6 5c2.4 1.7 4.4 2.5 6.6 2.8C5.7 5.5 5.5 3.1 5.7 1c3 4.2 7.2 4.1 9 10.1 1-.2 1.2-.9 1.8-2.3 1-2.6 3.4-3 5.1-1zM20 8.7a.7.7 0 1 0-1.4 0 .7.7 0 0 0 1.4 0",
  },
};

export function TeamIcon({ bot, name, avatar }: { bot: boolean; name: string; avatar?: string }) {
  const size = "size-5 shrink-0 @xs:size-6 @sm:size-7";
  if (bot) {
    return <img alt="Bot" src={BOT_AVATAR} className={size} />;
  }
  // Opponent fixtures expose a club name, not a private avatar URL.
  if (!avatar) {
    return (
      <span
        aria-hidden="true"
        className={`${size} grid place-items-center rounded-full bg-slate-700 text-xs font-bold uppercase text-sky-100`}
      >
        {Array.from(name.trim())[0]}
      </span>
    );
  }
  return (
    <img
      alt=""
      src={avatar}
      className={`${size} rounded-full object-cover`}
      onError={(event) => {
        if (event.currentTarget.getAttribute("src") !== DEFAULT_AVATAR_128) {
          event.currentTarget.src = DEFAULT_AVATAR_128;
        }
      }}
    />
  );
}

export function CompetitionIcon({ type }: { type: ScheduledMatchFixture["competitionType"] }) {
  const icon = competitions[type];
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="currentColor"
      className={`mx-auto shrink-0 ${type === "league" ? "size-5 @sm:size-6" : "size-4 @sm:size-5"} ${icon.color}`}
    >
      <path fillRule="evenodd" d={icon.path} />
    </svg>
  );
}

export function MatchTooltip({
  label,
  description = label,
  textTrigger = false,
  children,
}: {
  label: string;
  description?: ReactNode;
  textTrigger?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip open={open} onOpenChange={setOpen} disableHoverableContent>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          onClick={(event) => {
            event.preventDefault();
            setOpen(true);
          }}
          className={`focus-visible:ring-2 focus-visible:ring-sky-300 focus-visible:ring-inset ${textTrigger ? "[font-family:inherit] [text-align:inherit]" : "grid size-8 shrink-0 place-items-center rounded-full @sm:size-9"}`}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent className="pointer-events-none max-w-[80vw] bg-slate-950 text-slate-100">
        {description}
      </TooltipContent>
    </Tooltip>
  );
}

const cupPhases = ["Round of 16", "Quarter-Final", "Semi-Final", "Final"];

type MatchType = Pick<ScheduledMatchFixture, "competitionType" | "cupRound">;

export function cupPhase({ competitionType, cupRound }: MatchType) {
  return competitionType === "cup" && cupRound ? cupPhases[cupRound - 1] : undefined;
}

export function MatchTypeIcon({ match }: { match: MatchType }) {
  const { competitionType } = match;
  const phase = cupPhase(match);
  const label = competitions[competitionType].label;
  return (
    <MatchTooltip label={phase ? label + " · " + phase : label}>
      <CompetitionIcon type={competitionType} />
    </MatchTooltip>
  );
}
